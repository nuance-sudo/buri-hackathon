FROM toyama-gpu:smoke
COPY forecast.py /var/task/forecast.py
CMD ["forecast.handler"]
